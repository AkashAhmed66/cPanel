import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Signatures follow the Standard Webhooks scheme, so existing verification libraries work:
 *   webhook-id, webhook-timestamp (seconds), webhook-signature: "v1,<base64 HMAC-SHA256>"
 *   signed content = `${id}.${timestamp}.${raw body}`, key = the base64 part of the `whsec_...` secret
 */
export const SECRET_PREFIX = 'whsec_';
export const generateSecret = () => SECRET_PREFIX + randomBytes(32).toString('base64');
const key = (secret: string) => Buffer.from(secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret, 'base64');

export function sign(secret: string, id: string, timestampSec: number, body: string): string {
  return 'v1,' + createHmac('sha256', key(secret)).update(`${id}.${timestampSec}.${body}`).digest('base64');
}

export function signedHeaders(secret: string, id: string, event: string, body: string, nowMs = Date.now()): Record<string, string> {
  const ts = Math.floor(nowMs / 1000);
  return { 'content-type': 'application/json', 'user-agent': 'panel-webhooks', 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': sign(secret, id, ts, body), 'x-panel-event': event };
}

/** What a receiver does (used by the tests and shown in docs/webhooks.md). `toleranceSec` rejects replays of old deliveries. */
export function verify(secret: string, headers: Record<string, string | undefined>, body: string, toleranceSec = 300, nowMs = Date.now()): boolean {
  const id = headers['webhook-id'], ts = Number(headers['webhook-timestamp']), sigs = (headers['webhook-signature'] ?? '').split(' ');
  if (!id || !Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > toleranceSec) return false;
  const want = Buffer.from(sign(secret, id, ts, body));
  return sigs.some((s) => { const got = Buffer.from(s); return got.length === want.length && timingSafeEqual(got, want); });
}
