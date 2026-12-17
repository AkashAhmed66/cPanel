import { PdnsError, PdnsUnavailableError, type PdnsApi, type PdnsChange, type PdnsRRSet } from '../src/dns/pdns.client';

/** In-memory stand-in for PowerDNS with the behaviours the panel relies on (SOA/NS on create, REPLACE/DELETE, conflicts). */
export class FakePdns implements PdnsApi {
  zones = new Map<string, PdnsRRSet[]>(); down = false; serial = 1; patches: PdnsChange[][] = [];
  private guard() { if (this.down) throw new PdnsUnavailableError(); }
  async listZones() { this.guard(); return [...this.zones.keys()].map((name) => ({ name, kind: 'Native', serial: this.serial })); }
  async getZone(name: string) { this.guard(); const r = this.zones.get(name); return r ? { name, kind: 'Native', serial: this.serial, rrsets: r.map((s) => ({ ...s, records: s.records.map((x) => ({ ...x })) })) } : null; }
  async createZone(name: string, nameservers: string[]) {
    this.guard();
    if (this.zones.has(name)) throw new PdnsError(409, `Domain '${name}.' already exists`);
    this.zones.set(name, [
      { name, type: 'SOA', ttl: 3600, records: [{ content: 'a.misconfigured.powerdns.server. hostmaster.' + name + '. 0 10800 3600 604800 3600', disabled: false }] },
      { name, type: 'NS', ttl: 3600, records: nameservers.map((n) => ({ content: n.endsWith('.') ? n : n + '.', disabled: false })) },
    ]);
  }
  async deleteZone(name: string) { this.guard(); this.zones.delete(name); }
  async patchRRSets(zone: string, changes: PdnsChange[]) {
    this.guard(); this.patches.push(changes);
    const sets = this.zones.get(zone)!;
    for (const c of changes) {
      const i = sets.findIndex((s) => s.name === c.name && s.type === c.type);
      if (c.changetype === 'DELETE') { if (i >= 0) sets.splice(i, 1); continue; }
      const { changetype, ...rest } = c;
      if (i >= 0) sets[i] = { ...rest, name: c.name }; else sets.push({ ...rest, name: c.name });
    }
    this.serial++;
  }
  /** test helper */
  sets(zone: string, type?: string) { return (this.zones.get(zone) ?? []).filter((s) => !type || s.type === type); }
}
