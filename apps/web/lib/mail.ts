export interface MailPort { port: number; name: string; hostPort: number }
export type MailStatus =
  | { installed: false; ports: MailPort[]; publicIp: string | null }
  | {
    installed: true; status: 'installing' | 'running' | 'stopped' | 'failed'; version: string; hostname: string; state: string | null; health: string | null; lastError: string | null;
    webmail: { enabled: boolean; domains: { id: string; name: string }[] }; ports: MailPort[]; publicIp: string | null; createdAt: string;
  };
export type Tone = 'pass' | 'warn' | 'fail' | 'info';
export interface Check { id: string; label: string; status: Tone; detail: string; fix?: string }
export interface Preflight { publicIp: string | null; portOffset: number; ports: MailPort[]; checks: Check[] }
export interface DnsResult { server: string; status: 'match' | 'missing' | 'differs' | 'error'; answers: string[]; error?: string }
export interface MailRecord { name: string; type: string; ttl: number; content: string; display: string; purpose: 'mx' | 'host' | 'spf' | 'dkim' | 'dmarc' | 'autoconfig' | 'srv'; results: DnsResult[]; ok: boolean }
export interface RecordsView { domain: string; hostedZone: string | null; mode: 'managed' | 'external'; dnsPublished: boolean; records: MailRecord[] }
export interface MailDomainRow { name: string; dnsPublished: boolean; hostedZone: string | null; createdAt: string; mailHost: string | null }
export interface MailboxRow { id: string; email: string; quotaMb: number | null; usedBytes: number; suspended: boolean; aliases: string[] }
export interface ListRow { id: string; email: string; recipients: string[] }
export interface QueueRow { id: string; from: string; size: number; nextRetry: string | null; createdAt: string | null; recipients: { address: string; status: string }[] }
export interface Deliverability { domain: string; summary: 'ready' | 'mostly_ready' | 'needs_attention'; failures: number; warnings: number; checks: Check[]; disclaimer: string }

export const TONE_CLASS: Record<Tone, string> = { pass: 'bg-ok', warn: 'bg-warn', fail: 'bg-bad', info: 'bg-mute' };
export const SUMMARY_TEXT: Record<Deliverability['summary'], string> = { ready: 'Set up correctly', mostly_ready: 'Mostly ready', needs_attention: 'Needs attention' };

/** Mail server state as one dot colour: green = running and healthy, amber = starting or changing, red = failed, grey = stopped. */
export function mailTone(s: Extract<MailStatus, { installed: true }>): string {
  if (s.status === 'failed' || s.health === 'unhealthy') return 'bg-bad';
  if (s.status === 'stopped') return 'bg-mute';
  if (s.status === 'installing' || s.health === 'starting') return 'bg-warn';
  return 'bg-ok';
}

/** One line for a DNS record: published here / visible publicly / missing. */
export function recordState(r: Pick<MailRecord, 'results' | 'ok'>): { label: string; tone: Tone } {
  if (r.ok) return { label: 'Published', tone: 'pass' };
  const anyMatch = r.results.some((x) => x.status === 'match');
  if (anyMatch) return { label: 'Not visible everywhere yet', tone: 'warn' };
  if (r.results.every((x) => x.status === 'error')) return { label: 'Could not check', tone: 'info' };
  return { label: 'Missing', tone: 'fail' };
}

/** Records grouped for display, in the order people set them up. */
export const PURPOSE_ORDER: MailRecord['purpose'][] = ['mx', 'host', 'spf', 'dkim', 'dmarc', 'srv', 'autoconfig'];
export const PURPOSE_LABEL: Record<MailRecord['purpose'], string> = { mx: 'Mail delivery (MX)', host: 'Mail host address', spf: 'SPF', dkim: 'DKIM', dmarc: 'DMARC', srv: 'Client discovery (SRV)', autoconfig: 'Client auto-setup' };
export function groupRecords(rs: MailRecord[]): { purpose: MailRecord['purpose']; label: string; records: MailRecord[] }[] {
  return PURPOSE_ORDER.map((p) => ({ purpose: p, label: PURPOSE_LABEL[p], records: rs.filter((r) => r.purpose === p) })).filter((g) => g.records.length > 0);
}

/** "mail.example.com" → the panel domain suggestion for webmail. */
export const suggestWebmailHost = (domain: string) => `webmail.${domain}`;

export function quotaText(m: Pick<MailboxRow, 'quotaMb' | 'usedBytes'>): string {
  const used = m.usedBytes >= 1048576 ? `${(m.usedBytes / 1048576).toFixed(m.usedBytes >= 10485760 ? 0 : 1)} MB` : `${Math.round(m.usedBytes / 1024)} KB`;
  return m.quotaMb === null ? `${used} used` : `${used} of ${m.quotaMb} MB`;
}
/** 0..1, or null when there is no quota. */
export const quotaFraction = (m: Pick<MailboxRow, 'quotaMb' | 'usedBytes'>) => (m.quotaMb ? Math.min(1, m.usedBytes / (m.quotaMb * 1048576)) : null);

/** Recipients textarea → list: split on commas, semicolons, whitespace; drop empties and duplicates. */
export function parseRecipients(text: string): string[] { return [...new Set(text.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))]; }
export const isEmail = (s: string) => /^[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}$/.test(s);
