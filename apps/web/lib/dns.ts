export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'CAA', 'PTR'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

export interface ZoneInfo { name: string; kind: string; serial: number }
export interface RRSetView { name: string; label: string; type: string; ttl: number; records: { content: string; disabled: boolean; display: string }[] }
export interface ZoneView { name: string; kind: string; serial: number; total: number; rrsets: RRSetView[] }
export interface DnsStatus { available: boolean; zones: number; publicIp: string | null; nameservers: string[]; hostmaster: string | null; error?: string }
export interface CheckResult { name: string; type: string; expected: string[]; propagated: boolean; results: { server: string; answers: string[]; status: 'match' | 'differs' | 'missing' | 'error'; error?: string }[] }
export interface Delegation {
  zone: string; status: 'delegated' | 'partial' | 'not_delegated' | 'unknown'; expected: string[]; actual: string[]; issues: string[]; lookupError: string | null;
  glue: { host: string; addresses: string[]; hasAddress: boolean; published: string[]; publishedMatches: boolean }[];
  registrar: { nameservers: string[]; glue: { host: string; addresses: string[] }[] };
}

/** One-line help shown while editing, per record type. */
export const TYPE_HELP: Record<RecordType, { placeholder: string; hint: string }> = {
  A: { placeholder: '192.0.2.1', hint: 'An IPv4 address' },
  AAAA: { placeholder: '2001:db8::1', hint: 'An IPv6 address' },
  CNAME: { placeholder: 'target.example.com', hint: 'An alias to another name. Use @ for the zone apex. Cannot share a name with other records.' },
  MX: { placeholder: '10 mail.example.com', hint: 'Priority, then the mail server name' },
  TXT: { placeholder: 'v=spf1 mx -all', hint: 'Plain text; quoting and splitting long values is handled for you' },
  NS: { placeholder: 'ns1.example.com', hint: 'A nameserver for this name' },
  SRV: { placeholder: '10 5 5060 sip.example.com', hint: 'Priority, weight, port, target' },
  CAA: { placeholder: '0 issue letsencrypt.org', hint: 'Flags, tag (issue, issuewild, iodef), value' },
  PTR: { placeholder: 'host.example.com', hint: 'Reverse-lookup target' },
};

export const TTL_PRESETS: [string, number][] = [['1 minute', 60], ['5 minutes', 300], ['1 hour', 3600], ['4 hours', 14400], ['1 day', 86400]];
export const ttlText = (s: number) => (s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);
export const statusTone = (s: string) => (s === 'match' || s === 'delegated' ? 'text-ok' : s === 'differs' || s === 'partial' ? 'text-warn' : s === 'missing' || s === 'not_delegated' ? 'text-bad' : 'text-mute');
