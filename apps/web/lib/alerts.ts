export type Severity = 'info' | 'warning' | 'critical';
export type ChannelKind = 'telegram' | 'discord' | 'email';
export interface RuleType { type: string; group: string; label: string; description: string; defaults: { params: Record<string, unknown>; severity: Severity; durationMin: number } }
export interface Rule { id: string; name: string; type: string; params: Record<string, unknown>; severity: Severity; durationMin: number; repeatMin: number; channelIds: string[]; enabled: boolean }
export interface AlertNote { channelId: string; kind: string; status: 'pending' | 'sent' | 'dead'; attempts: number; lastError: string | null }
export interface Alert {
  id: string; rule: string; type: string | null; subject: string; state: 'pending' | 'firing' | 'resolved'; severity: Severity; summary: string; startedAt: string; firedAt: string | null;
  resolvedAt: string | null; silencedUntil: string | null; notifications: AlertNote[];
}
export interface AlertList { firing: Alert[]; pending: Alert[]; resolved: Alert[] }
export interface Channel { id: string; name: string; kind: ChannelKind; enabled: boolean; description: string }

export const SEVERITY_TONE: Record<Severity, string> = { critical: 'border-bad/40 bg-bad/10 text-bad', warning: 'border-warn bg-warn/10 text-warn', info: 'border-line text-mute' };

/** The numbers a rule type asks for, in the order the form shows them. */
export interface ParamField { key: string; label: string; unit: string; min: number; max: number; optional?: boolean; text?: boolean }
const PARAMS: Record<string, ParamField[]> = {
  'host.cpu': [{ key: 'threshold', label: 'At or above', unit: '%', min: 1, max: 100 }],
  'host.memory': [{ key: 'threshold', label: 'At or above', unit: '%', min: 1, max: 100 }],
  'host.disk': [{ key: 'threshold', label: 'At or above', unit: '% full', min: 1, max: 100 }, { key: 'mount', label: 'Only this mount (optional)', unit: '', min: 0, max: 0, optional: true, text: true }],
  'cert.expiring': [{ key: 'days', label: 'Days left or fewer', unit: 'days', min: 1, max: 90 }],
  'backup.stale': [{ key: 'hours', label: 'Older than', unit: 'hours', min: 1, max: 720 }],
};
export const paramFields = (type: string): ParamField[] => PARAMS[type] ?? [];

/** The values from the form as the API wants them: numbers as numbers, empty optional text left out. */
export function buildParams(type: string, raw: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of paramFields(type)) { const v = (raw[f.key] ?? '').trim(); if (v === '') continue; out[f.key] = f.text ? v : Number(v); }
  return out;
}

/** One line saying what a rule watches for, from its type and numbers. */
export function describeRule(r: Pick<Rule, 'type' | 'params' | 'durationMin'>): string {
  const p = r.params as any; const dur = r.durationMin ? ` for ${r.durationMin} min` : '';
  switch (r.type) {
    case 'host.cpu': return `CPU at or above ${p.threshold}%${dur}`;
    case 'host.memory': return `Memory at or above ${p.threshold}%${dur}`;
    case 'host.disk': return `${p.mount ? `Disk ${p.mount}` : 'Any disk'} at or above ${p.threshold}% full${dur}`;
    case 'container.down': return `A container that should run is not running${dur}`;
    case 'container.unhealthy': return `A container is unhealthy or restarting${dur}`;
    case 'domain.unreachable': return `A website does not answer${dur}`;
    case 'cert.expiring': return `A certificate has ${p.days} days or fewer left`;
    case 'backup.stale': return `No successful backup in ${p.hours} hours`;
    case 'agent.unreachable': return `The host agent does not answer${dur}`;
    default: return r.type;
  }
}

/** "3 min", "2 h 10 min", "4 d" since a time. */
export function sinceText(from: string | null, now = Date.now()): string {
  if (!from) return '';
  const m = Math.max(0, Math.floor((now - new Date(from).getTime()) / 60000));
  if (m < 1) return 'less than a minute';
  if (m < 60) return `${m} min`; if (m < 1440) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; return `${Math.floor(m / 1440)} d`;
}

export const isSilenced = (a: Pick<Alert, 'silencedUntil'>, now = Date.now()) => !!a.silencedUntil && new Date(a.silencedUntil).getTime() > now;

/** The form's fields per channel kind, and how they become the API's config. */
export interface ChannelField { key: string; label: string; type: 'text' | 'password' | 'number' | 'select' | 'list'; placeholder?: string; options?: string[]; optional?: boolean }
export const CHANNEL_FIELDS: Record<ChannelKind, ChannelField[]> = {
  telegram: [{ key: 'botToken', label: 'Bot token', type: 'password', placeholder: '123456789:AAH…' }, { key: 'chatId', label: 'Chat id', type: 'text', placeholder: '-1001234567890 or @channel' }],
  discord: [{ key: 'url', label: 'Webhook address', type: 'password', placeholder: 'https://discord.com/api/webhooks/…' }],
  email: [{ key: 'host', label: 'SMTP server', type: 'text', placeholder: 'smtp.example.com' }, { key: 'port', label: 'Port', type: 'number', placeholder: '587' }, { key: 'security', label: 'Encryption', type: 'select', options: ['starttls', 'tls', 'none'] },
    { key: 'username', label: 'Username', type: 'text', optional: true }, { key: 'password', label: 'Password', type: 'password', optional: true }, { key: 'from', label: 'From', type: 'text', placeholder: 'panel@example.com' }, { key: 'to', label: 'To (comma separated)', type: 'list' }],
};
export function buildChannelConfig(kind: ChannelKind, raw: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of CHANNEL_FIELDS[kind]) {
    const v = (raw[f.key] ?? '').trim(); if (v === '') continue;
    out[f.key] = f.type === 'number' ? Number(v) : f.type === 'list' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v;
  }
  if (kind === 'email' && out.security === undefined) out.security = 'starttls';
  return out;
}
