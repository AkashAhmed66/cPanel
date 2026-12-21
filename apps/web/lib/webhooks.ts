export interface WebhookEventInfo { name: string; group: string; description: string }
export interface Webhook {
  id: string; name: string; url: string; events: string[]; enabled: boolean; disabledReason: string | null; consecutiveFails: number;
  lastDeliveryAt: string | null; lastStatus: 'succeeded' | 'failed' | null; createdAt: string; pending: number;
}
export interface Delivery {
  id: string; event: string; status: 'pending' | 'succeeded' | 'failed' | 'dead'; attempts: number; nextAttemptAt: string | null; lastStatusCode: number | null;
  lastError: string | null; durationMs: number | null; createdAt: string; finishedAt: string | null; payload: unknown;
}

/** Events by group, groups in the order they first appear. */
export function groupEvents(events: WebhookEventInfo[]): { group: string; events: WebhookEventInfo[] }[] {
  const g = new Map<string, WebhookEventInfo[]>();
  for (const e of events) g.set(e.group, [...(g.get(e.group) ?? []), e]);
  return [...g].map(([group, list]) => ({ group, events: list }));
}

/** The address as shown in lists: host and a hint of the path. Chat-tool webhook addresses carry a secret in the path, so it is not spelled out. */
export function maskUrl(url: string): string {
  try { const u = new URL(url); return u.pathname.length > 1 || u.search ? `${u.protocol}//${u.host}/…` : `${u.protocol}//${u.host}`; } catch { return url.slice(0, 20) + '…'; }
}

export function deliveryTone(d: Pick<Delivery, 'status'>): { text: string; tone: 'ok' | 'bad' | 'warn' | 'mute' } {
  switch (d.status) {
    case 'succeeded': return { text: 'Delivered', tone: 'ok' };
    case 'pending': return { text: 'Will retry', tone: 'warn' };
    case 'dead': return { text: 'Gave up', tone: 'bad' };
    default: return { text: 'Failed', tone: 'bad' };
  }
}

export function endpointState(w: Pick<Webhook, 'enabled' | 'disabledReason' | 'lastStatus'>): { text: string; tone: 'ok' | 'bad' | 'warn' | 'mute'; detail: string | null } {
  if (!w.enabled) return { text: 'Off', tone: 'bad', detail: w.disabledReason };
  if (w.lastStatus === 'failed') return { text: 'Failing', tone: 'warn', detail: 'The last delivery failed' };
  return { text: 'On', tone: 'ok', detail: null };
}

/** Next retry in words ("in 4 min"), or "" when there is none. */
export function retryText(nextAttemptAt: string | null, now = Date.now()): string {
  if (!nextAttemptAt) return '';
  const s = Math.round((new Date(nextAttemptAt).getTime() - now) / 1000);
  if (s <= 5) return 'now';
  return s < 90 ? `in ${s} s` : s < 5400 ? `in ${Math.round(s / 60)} min` : `in ${Math.round(s / 3600)} h`;
}
