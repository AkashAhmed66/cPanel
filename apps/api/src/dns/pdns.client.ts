export class PdnsUnavailableError extends Error { constructor(m = 'The DNS server is unavailable') { super(m); this.name = 'PdnsUnavailableError'; } }
export class PdnsError extends Error { constructor(public status: number, m: string) { super(m); this.name = 'PdnsError'; } }

export interface PdnsRRSet { name: string; type: string; ttl: number; records: { content: string; disabled: boolean }[] }
export interface PdnsZoneInfo { name: string; kind: string; serial: number }
export type PdnsChange = ({ changetype: 'REPLACE' } & PdnsRRSet) | { changetype: 'DELETE'; name: string; type: string };

/** What the panel needs from the authoritative server. Names here never carry a trailing dot; the client adds/removes it. */
export interface PdnsApi {
  listZones(): Promise<PdnsZoneInfo[]>;
  getZone(name: string): Promise<(PdnsZoneInfo & { rrsets: PdnsRRSet[] }) | null>;
  createZone(name: string, nameservers: string[]): Promise<void>;
  deleteZone(name: string): Promise<void>;
  patchRRSets(zone: string, changes: PdnsChange[]): Promise<void>;
}

const dot = (n: string) => (n.endsWith('.') ? n : n + '.');
const undot = (n: string) => n.replace(/\.$/, '');

export class PdnsClient implements PdnsApi {
  constructor(private baseUrl: string, private apiKey: string, private fetchFn: typeof fetch = fetch, private timeoutMs = 10_000) {}

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl.replace(/\/$/, '')}/api/v1/servers/localhost${path}`, {
        method, headers: { 'X-API-Key': this.apiKey, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch { throw new PdnsUnavailableError(); }
    if (res.status === 401 || res.status === 403) throw new PdnsUnavailableError('The DNS server rejected the panel\'s API key');
    if (res.status >= 500) throw new PdnsUnavailableError(`The DNS server returned an error (${res.status})`);
    if (res.status >= 400 && res.status !== 404) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      throw new PdnsError(res.status, j.error ?? `DNS server rejected the request (${res.status})`);
    }
    return res;
  }

  async listZones() {
    const r = (await (await this.call('GET', '/zones')).json()) as { name: string; kind: string; serial: number }[];
    return r.map((z) => ({ name: undot(z.name), kind: z.kind, serial: z.serial }));
  }
  async getZone(name: string) {
    const res = await this.call('GET', `/zones/${encodeURIComponent(dot(name))}`);
    if (res.status === 404) return null;
    const z = (await res.json()) as { name: string; kind: string; serial: number; rrsets: { name: string; type: string; ttl: number; records: { content: string; disabled: boolean }[] }[] };
    return { name: undot(z.name), kind: z.kind, serial: z.serial, rrsets: z.rrsets.map((s) => ({ name: undot(s.name), type: s.type, ttl: s.ttl, records: s.records })) };
  }
  async createZone(name: string, nameservers: string[]) {
    await this.call('POST', '/zones', { name: dot(name), kind: 'Native', nameservers: nameservers.map(dot), soa_edit_api: 'INCEPTION-INCREMENT' });
  }
  async deleteZone(name: string) { await this.call('DELETE', `/zones/${encodeURIComponent(dot(name))}`); }
  async patchRRSets(zone: string, changes: PdnsChange[]) {
    await this.call('PATCH', `/zones/${encodeURIComponent(dot(zone))}`, {
      rrsets: changes.map((c) => (c.changetype === 'DELETE' ? { name: dot(c.name), type: c.type, changetype: 'DELETE', records: [] } : { name: dot(c.name), type: c.type, ttl: c.ttl, changetype: 'REPLACE', records: c.records })),
    });
  }
}

/** Used when no DNS server is configured: every call reports unavailable instead of crashing. */
export class DisabledPdns implements PdnsApi {
  private no(): never { throw new PdnsUnavailableError('No DNS server is configured for this panel'); }
  listZones(): Promise<PdnsZoneInfo[]> { return this.no(); }
  getZone(): Promise<never> { return this.no(); }
  createZone(): Promise<void> { return this.no(); }
  deleteZone(): Promise<void> { return this.no(); }
  patchRRSets(): Promise<void> { return this.no(); }
}
