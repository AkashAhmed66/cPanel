import { promises as dns } from 'node:dns';
import type { DnsQuery } from './dns.service';

/** Converts Node's resolver output into the textual forms PowerDNS uses, so answers can be compared. */
export function answersToText(type: string, raw: any[]): string[] {
  switch (type) {
    case 'MX': return raw.map((r) => `${r.priority} ${r.exchange}`);
    case 'TXT': return raw.map((chunks: string[]) => chunks.join(''));
    case 'SOA': return [raw.length ? `${raw[0].nsname} ${raw[0].hostmaster}` : ''].filter(Boolean); // serial changes on every edit, so only the names are compared
    case 'SRV': return raw.map((r) => `${r.priority} ${r.weight} ${r.port} ${r.name}`);
    case 'CAA': return raw.map((r) => { const tag = ['issue', 'issuewild', 'iodef', 'contactemail', 'contactphone'].find((t) => t in r) ?? 'issue'; return `${r.critical ? 128 : 0} ${tag} "${r[tag]}"`; });
    default: return raw.map(String);
  }
}

/**
 * Real resolver. "authoritative" means the panel's own PowerDNS (reached by its Docker hostname); anything else is an IP
 * of a public resolver. "No such record" is an empty answer, not an error.
 */
export function makeDnsQuery(authoritativeHost: string | null): DnsQuery {
  return async (server, name, type) => {
    const r = new dns.Resolver({ timeout: 3000, tries: 1 });
    let ip = server;
    if (server === 'authoritative') {
      if (!authoritativeHost) throw new Error('No local DNS server is configured');
      ip = (await dns.lookup(authoritativeHost, { family: 4 })).address;
    }
    r.setServers([ip]);
    try { return answersToText(type, (type === 'SOA' ? [await r.resolveSoa(name)] : await r.resolve(name, type as any)) as any[]); }
    catch (e: any) { if (['ENODATA', 'ENOTFOUND', 'NXDOMAIN', 'ENOENT'].includes(e?.code)) return []; throw e; }
  };
}
