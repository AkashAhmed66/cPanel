export interface AuditItem { id: string; actorId: string | null; actorEmail: string | null; action: string; target: string | null; meta: Record<string, unknown> | null; createdAt: string }
export interface AuditPage { items: AuditItem[]; next: string | null }

/** Who did it: the person's email, "the system" for things nobody signed in for (schedules, the command line), or "a removed account". */
export function actorLabel(i: Pick<AuditItem, 'actorId' | 'actorEmail' | 'action'>): string {
  if (i.actorEmail) return i.actorEmail;
  if (i.actorId) return 'a removed account';
  return i.action.endsWith('.cli') ? 'someone on the server' : 'the system';
}

/** The `?` query for the list: only what is set, the prefix trimmed. */
export function auditQuery(o: { action?: string; before?: string | null; limit?: number }): string {
  const p = new URLSearchParams(); p.set('limit', String(o.limit ?? 50));
  const a = (o.action ?? '').trim(); if (a) p.set('action', a);
  if (o.before) p.set('before', o.before);
  return '?' + p.toString();
}

/** One short line of the details; long values are cut. Nothing here is secret: the API redacts those when an entry is written. */
export function metaSummary(meta: AuditItem['meta'], max = 140): string {
  if (!meta || typeof meta !== 'object') return '';
  const s = Object.entries(meta).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
