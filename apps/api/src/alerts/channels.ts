import { z } from 'zod';
import type { AlertRecord, ChannelKind, NotifyKind, RuleRecord } from './types';
import type { SmtpConfig } from './smtp';

const email = z.string().trim().max(200).email();
export const CHANNEL_SCHEMAS = {
  telegram: z.object({ botToken: z.string().trim().regex(/^\d{5,}:[A-Za-z0-9_-]{20,}$/, 'That does not look like a bot token (123456:ABC…)'), chatId: z.string().trim().regex(/^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/, 'A chat id is a number (negative for groups) or @channelname') }).strict(),
  discord: z.object({ url: z.string().trim().max(500).url().refine((u) => { try { const x = new URL(u); return x.protocol === 'https:' && /^(discord|discordapp)\.com$/.test(x.hostname) && x.pathname.startsWith('/api/webhooks/'); } catch { return false; } }, 'Use a Discord webhook address (https://discord.com/api/webhooks/…)') }).strict(),
  email: z.object({
    host: z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.-]+$|^\[[0-9a-fA-F:]+\]$/, 'Not a host name'), port: z.number().int().min(1).max(65535), security: z.enum(['starttls', 'tls', 'none']).default('starttls'),
    username: z.string().max(200).optional(), password: z.string().max(500).optional(), from: email, to: z.array(email).min(1).max(10),
  }).strict().refine((c) => !c.username || c.security !== 'none', 'A login needs an encrypted connection (STARTTLS or TLS)'),
} as const;
export type ChannelConfig = { telegram: z.infer<typeof CHANNEL_SCHEMAS.telegram>; discord: z.infer<typeof CHANNEL_SCHEMAS.discord>; email: SmtpConfig };

/** What the list shows about a channel: where it goes, never the secrets. */
export function describeChannel(kind: ChannelKind, c: any): string {
  if (kind === 'telegram') return `Telegram chat ${c.chatId}`;
  if (kind === 'discord') return `Discord (${new URL(c.url).host})`;
  return `Email to ${c.to.join(', ')} via ${c.host}:${c.port}`;
}

export interface Notification { title: string; text: string; severity: string; kind: NotifyKind }
const ICON: Record<string, string> = { critical: '🔴', warning: '🟠', info: '🔵' };
const fmt = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

export function renderNotification(a: Pick<AlertRecord, 'summary' | 'severity' | 'startedAt' | 'firedAt' | 'resolvedAt' | 'subject'>, rule: Pick<RuleRecord, 'name'>, kind: NotifyKind, panelUrl?: string): Notification {
  const sev = a.severity.toUpperCase();
  const head = kind === 'resolved' ? `✅ RESOLVED: ${rule.name}` : `${ICON[a.severity] ?? '⚠️'} ${sev}${kind === 'repeat' ? ' (still firing)' : ''}: ${rule.name}`;
  const lines = [head, a.summary, kind === 'resolved' ? `Started ${fmt(a.firedAt ?? a.startedAt)}, resolved ${fmt(a.resolvedAt ?? new Date())}` : `Since ${fmt(a.firedAt ?? a.startedAt)}`];
  if (panelUrl) lines.push(`${panelUrl.replace(/\/$/, '')}/monitoring`);
  return { title: head, text: lines.join('\n'), severity: a.severity, kind };
}

export const TEST_NOTIFICATION: Notification = { title: 'Test notification', text: '✅ Test notification from your panel\nIf you can read this, alerts sent to this channel will arrive.', severity: 'info', kind: 'firing' };
